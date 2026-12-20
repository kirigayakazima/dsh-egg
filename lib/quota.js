// dsh-egg 额度读数：只读各来源本机登录态 → 查询/读取剩余额度。
// 不写任何凭据文件、不刷新 token、不打印任何 token；出错只回脱敏后的短消息。
// 六个来源彼此独立（Promise.allSettled 风格），一家失败不影响其它家读数。
import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SOURCE_DEFAULTS } from './config.js'

const DEFAULT_TTL_MS = 60_000
const ERROR_TTL_MS = 15_000
const SOURCE_TIMEOUT_MS = 25_000

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function num(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); if (Number.isFinite(n)) return n }
  return undefined
}

/** 金额/积分显示：最多两位小数，千分位。 */
export function fmtAmount(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—'
  const r = Math.round(v * 100) / 100
  try { return r.toLocaleString('en-US', { maximumFractionDigits: 2 }) } catch { return String(r) }
}

function pad2(n) { return String(n).padStart(2, '0') }
/** 本地时间 YYYY-MM-DD HH:mm */
export function fmtDateTime(ms) {
  const n = num(ms)
  if (n === undefined || n <= 0) return ''
  const d = new Date(n)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 把可能混进错误消息的凭据形状全部抹掉，只留短消息。 */
export function redact(text, max = 260) {
  let s = String(text ?? '')
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer ***')
  s = s.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '***')
  s = s.replace(/\b(?:pt|jt|mmoat|dshm|sk)[-_][A-Za-z0-9_-]{4,}/gi, '***')
  s = s.replace(/[A-Za-z0-9_+/=-]{40,}/g, '***')
  s = s.replace(/\s+/g, ' ').trim()
  return s.slice(0, max)
}

function withTimeout(promise, ms, label) {
  let timer
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} 超时（${Math.round(ms / 1000)}s）`)), ms) })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

async function readJsonText(file) {
  const raw = await readFile(file, 'utf8')
  return JSON.parse(raw.replace(/^\uFEFF/, ''))
}

/** 读取某个上游 JSON；错误只报 HTTP 状态，不回显响应体（可能带敏感信息）。 */
async function fetchJson(url, init, label) {
  const res = await fetch(url, init)
  if (!res.ok) {
    let code = ''
    try {
      const j = await res.json()
      code = redact(j?.base_resp?.status_msg || j?.msg || j?.message || j?.error?.message || '', 80)
    } catch {}
    throw new Error(`${label} HTTP ${res.status}${code ? ' · ' + code : ''}`)
  }
  return res.json()
}

// ───────────────────────── WorkBuddy 国内 ─────────────────────────
/** 解析 get-user-resource 响应（与 dsh-connect-workbuddy 的 fetchCredits 同口径）。 */
export function parseWorkBuddyCredits(envelope) {
  if (!envelope || typeof envelope !== 'object') throw new Error('WorkBuddy 响应为空')
  if (envelope.code !== undefined && Number(envelope.code) !== 0) throw new Error(`WorkBuddy 业务码 ${envelope.code}${envelope.msg ? ' · ' + redact(envelope.msg, 80) : ''}`)
  const inner = envelope.data?.Response?.Data ?? envelope.data?.Data ?? envelope.Data ?? {}
  const list = Array.isArray(inner.Accounts) ? inner.Accounts : []
  const nowMs = Date.now()
  let total = 0
  let sizeSum = 0
  let nearestExpiryMs
  const parts = []
  for (const ac of list) {
    if (!ac || typeof ac !== 'object') continue
    const unitRaw = ac.CapacityUnit
    const hasUnit = typeof unitRaw === 'string' && unitRaw.trim() !== ''
    const unit = hasUnit ? unitRaw.trim().toLowerCase() : ''
    const isCredits = unit === 'credits' || unit === 'credit'
    const sub = typeof ac.SubProductCode === 'string' && ac.SubProductCode.toLowerCase().includes('resource_points')
    if (hasUnit ? !isCredits : sub) continue
    const n = (k) => (typeof ac[k] === 'number' ? ac[k] : 0)
    const precise = (k) => {
      const raw = ac[`${k}Precise`]
      if (typeof raw === 'string' && raw !== '') { const p = Number.parseFloat(raw); if (Number.isFinite(p)) return p }
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw
      return n(k)
    }
    const monthly = n('CapacityType') === 4
    const size = precise('CycleCapacitySize') || precise('CapacitySize')
    const remainRaw = (ac.CycleCapacityRemain !== undefined || ac.CycleCapacityRemainPrecise !== undefined) ? precise('CycleCapacityRemain') : precise('CapacityRemain')
    const remain = Math.max(0, remainRaw)
    const parseDate = (raw) => {
      if (typeof raw === 'number' && raw > 0xe8d4a51000) return raw
      if (typeof raw === 'string' && raw.trim() !== '') { const p = Date.parse(raw); if (!Number.isNaN(p)) return p }
      return undefined
    }
    const cycleEndMs = parseDate(ac.CycleEndTime)
    const expiresAtMs = monthly ? undefined : parseDate(ac.ExpiredTime) ?? cycleEndMs
    sizeSum += size
    if (!monthly && (remain <= 0 || (expiresAtMs !== undefined && expiresAtMs <= nowMs))) continue
    total += remain
    if (expiresAtMs !== undefined && (nearestExpiryMs === undefined || expiresAtMs < nearestExpiryMs)) nearestExpiryMs = expiresAtMs
    parts.push({
      name: typeof ac.PackageName === 'string' ? ac.PackageName : '积分包',
      remain: Math.round(remain * 100) / 100,
      size: Math.round(size * 100) / 100,
      monthly,
      ...(monthly && cycleEndMs ? { renewAt: cycleEndMs + 1000 } : {}),
      ...(expiresAtMs !== undefined ? { expiresAt: expiresAtMs } : {}),
    })
  }
  parts.sort((a, b) => b.remain - a.remain)
  const usable = parts.filter((p) => p.remain > 0).length
  const summaryBits = [`${usable} 个有余额的积分包`]
  if (nearestExpiryMs !== undefined) summaryBits.push(`最近到期 ${fmtDateTime(nearestExpiryMs)}`)
  return {
    kind: 'credits', unit: '积分',
    remaining: Math.round(total * 100) / 100,
    total: Math.round(sizeSum * 100) / 100,
    used: Math.round(Math.max(0, sizeSum - total) * 100) / 100,
    parts: parts.slice(0, 8),
    ...(nearestExpiryMs !== undefined ? { nearestExpiryMs } : {}),
    summary: summaryBits.join(' · '),
  }
}

function resolveWorkBuddyBillingBase(domain, region, fallbackBase) {
  const host = String(domain || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
  const okCn = region === 'cn' && /(?:^|\.)(workbuddy|codebuddy)\.cn$/i.test(host)
  const okGlobal = region === 'global' && /(?:^|\.)(workbuddy|codebuddy)\.ai$/i.test(host)
  return (okCn || okGlobal) ? `https://${host}` : fallbackBase
}

async function queryWorkBuddyRegion(region, baseUrl, label) {
  const dir = join(dshHome(), 'workbuddy-vault', region)
  let files = []
  try { files = (await readdir(dir)).filter((f) => f.endsWith('.json')) } catch {}
  if (!files.length) throw new Error(`未找到 ${label} 登录凭据（先在 WorkBuddy 连接器里登录）`)
  const vaults = []
  for (const f of files) {
    try { const v = await readJsonText(join(dir, f)); if (v?.auth?.accessToken) vaults.push(v) } catch {}
  }
  if (!vaults.length) throw new Error(`${label} 凭据文件不可读`)
  vaults.sort((a, b) => (b.refreshedAtMs || 0) - (a.refreshedAtMs || 0))
  const vault = vaults[0]
  const auth = vault.auth || {}
  const account = vault.account || {}
  if (auth.expiresAt && Number(auth.expiresAt) * 1000 < Date.now() - 60_000) throw new Error(`${label} 登录凭据已过期（在 WorkBuddy 里重新登录）`)
  const now = new Date()
  const fmt = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  const headers = {
    Authorization: `Bearer ${auth.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(account.uid ? { 'X-User-Id': account.uid } : {}),
    ...(auth.domain ? { 'X-Domain': auth.domain } : {}),
  }
  const body = {
    PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3],
    PackageEndTimeRangeBegin: fmt(now),
    PackageEndTimeRangeEnd: fmt(new Date(now.getTime() + 3185136e6)),
  }
  const billingBase = resolveWorkBuddyBillingBase(auth.domain, region, baseUrl)
  const env = await fetchJson(`${billingBase}/v2/billing/meter/get-user-resource`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) }, label)
  const out = parseWorkBuddyCredits(env)
  return { ...out, ...(account.nickname ? { account: String(account.nickname).slice(0, 24) } : {}) }
}

function queryWorkBuddy() {
  return queryWorkBuddyRegion('cn', 'https://www.codebuddy.cn', 'WorkBuddy')
}

function queryWorkBuddyGlobal() {
  return queryWorkBuddyRegion('global', 'https://www.workbuddy.ai', 'WorkBuddy 国际')
}

// ───────────────────────── 千问办公 QwenWork ─────────────────────────
/** 读取 dsh-qwenwork-connector 的本地账号簿（accounts.json），换算成统一额度条目。 */
export function normalizeQwenAccounts(doc) {
  const accounts = Array.isArray(doc?.accounts) ? doc.accounts : []
  if (!accounts.length) throw new Error('千问办公尚未同步到账号（先在千问办公连接器里登录并同步）')
  let remaining = 0
  let seen = false
  const plans = []
  const parts = []
  let asOf = 0
  let renewsAt = 0
  let exceeded = false
  for (const a of accounts) {
    if (!a || typeof a !== 'object') continue
    const q = num(a.quota?.remaining) ?? num(a.balance)
    if (q === undefined) continue
    seen = true
    remaining += q
    if (a.quota?.exceeded === true) exceeded = true
    if (a.plan) plans.push(String(a.plan))
    const t = num(a.renewsAt) || 0
    if (t && (!renewsAt || t < renewsAt)) renewsAt = t
    if (num(a.syncedAt) && num(a.syncedAt) > asOf) asOf = num(a.syncedAt)
    parts.push({ name: a.plan ? String(a.plan) : (a.label || '千问办公'), remain: Math.round(q * 100) / 100, ...(t ? { renewsAt: t } : {}) })
  }
  if (!seen) throw new Error('千问办公账号簿里没有余额字段')
  const bits = []
  if (plans.length) bits.push([...new Set(plans)].join(' / '))
  if (renewsAt) bits.push(`额度周期到 ${fmtDateTime(renewsAt)}`)
  if (asOf) bits.push(`连接器缓存 · 同步于 ${fmtDateTime(asOf)}`)
  return {
    kind: 'credits', unit: '积分',
    remaining: Math.round(remaining * 100) / 100,
    plan: [...new Set(plans)].join(' / '),
    ...(renewsAt ? { renewsAt } : {}),
    ...(asOf ? { asOf } : {}),
    cached: true,
    parts,
    summary: bits.join(' · ') + (exceeded ? ' · 已超额' : ''),
  }
}

async function queryQwenWork() {
  const file = join(homedir(), '.dsh-qwenwork-connect', 'accounts.json')
  let doc
  try { doc = await readJsonText(file) } catch { throw new Error('未找到千问办公账号簿（~/.dsh-qwenwork-connect/accounts.json）') }
  return normalizeQwenAccounts(doc)
}

// ───────────────────────── Trae CN ─────────────────────────
/** 解析 web_user_ent_usage（与 dsh-connect-trae 的 toCredits 同口径）。 */
export function parseTraeUsage(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('Trae 响应为空')
  if (payload.code !== undefined && Number(payload.code) !== 0 && !payload.usage_summary) throw new Error(`Trae 业务码 ${payload.code}${payload.message ? ' · ' + redact(payload.message, 80) : ''}`)
  const round4 = (v) => Math.round(v * 1e4) / 1e4
  const rawPacks = Array.isArray(payload.user_entitlement_pack_list) ? payload.user_entitlement_pack_list : []
  const packs = []
  let general = 0
  let work = 0
  let sizeSum = 0
  let nearestExpiryMs
  for (const raw of rawPacks) {
    if (!raw || typeof raw !== 'object') continue
    const base = raw.entitlement_base_info || {}
    const quota = base.quota
    const extra = base.product_extra?.package_extra?.quota
    const limit = num(extra?.credits_limit) ?? num(quota?.credits_limit)
    const consumed = num(raw.usage?.credits_amount) ?? 0
    if (limit === undefined) continue
    const remain = round4(Math.max(0, limit - consumed))
    const endMs = (() => { const e = num(base.end_time); if (e === undefined || e <= 0) return undefined; return e > 0xe8d4a51000 ? e : e * 1000 })()
    sizeSum += limit
    const endpoint = num(base.available_endpoint)
    if (endpoint === 1) work += remain
    else general += remain
    if (remain > 0 && endMs !== undefined && (nearestExpiryMs === undefined || endMs < nearestExpiryMs)) nearestExpiryMs = endMs
    packs.push({
      name: typeof raw.display_desc === 'string' && raw.display_desc ? raw.display_desc : '积分包',
      remain: round4(remain), size: round4(limit), consumed: round4(consumed), endpoint,
      ...(endMs !== undefined ? { expiresAt: endMs } : {}),
    })
  }
  const summaryObj = payload.usage_summary || {}
  const totalAmount = num(summaryObj.total_amount)
  const consumedAmount = num(summaryObj.consumed_amount)
  let remaining = round4(general)
  if (!rawPacks.length) {
    remaining = num(payload.total_balance) ?? (totalAmount !== undefined ? round4(Math.max(0, totalAmount - (consumedAmount ?? 0))) : NaN)
    if (!Number.isFinite(remaining)) throw new Error('Trae 响应里没有可读的积分余额')
  }
  const total = num(payload.total_quota) ?? (totalAmount !== undefined ? totalAmount : sizeSum) ?? undefined
  packs.sort((a, b) => b.remain - a.remain)
  const usable = packs.filter((p) => p.remain > 0).length
  const bits = [`${usable} 个有余额的积分包`]
  if (work > 0) bits.push(`其中工作积分 ${fmtAmount(work)}`)
  if (nearestExpiryMs !== undefined) bits.push(`最近到期 ${fmtDateTime(nearestExpiryMs)}`)
  if (payload.is_credits_billing === true) bits.push('积分计费')
  if (payload.trial_status?.is_in_trial === true) bits.push('试用中')
  return {
    kind: 'credits', unit: '积分',
    remaining: round4(remaining), total, used: round4(Math.max(0, (total ?? remaining) - remaining)),
    ...(work > 0 ? { workRemaining: round4(work) } : {}),
    parts: packs.slice(0, 8),
    ...(nearestExpiryMs !== undefined ? { nearestExpiryMs } : {}),
    summary: bits.join(' · '),
  }
}

async function queryTrae() {
  let doc
  try { doc = await readJsonText(join(dshHome(), '.trae-auth.cn.json')) } catch { throw new Error('未找到 Trae CN 登录凭据（~/.dsh/.trae-auth.cn.json）') }
  const c = Array.isArray(doc.credentials) ? doc.credentials.find((x) => x && x.accessToken) : undefined
  if (!c) throw new Error('Trae CN 登录凭据为空')
  if (num(c.expiresAtMs) && c.expiresAtMs < Date.now() - 60_000) throw new Error('Trae CN 登录凭据已过期（在 Trae 里重新登录）')
  const payload = await fetchJson('https://api.trae.cn/trae/api/v2/pay/web_user_ent_usage', {
    method: 'POST',
    headers: {
      Authorization: `Cloud-IDE-JWT ${c.accessToken}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0',
      Origin: 'https://www.trae.cn',
      Referer: 'https://www.trae.cn/',
    },
    body: JSON.stringify({ require_usage: true }),
    signal: AbortSignal.timeout(15_000),
  }, 'Trae')
  return parseTraeUsage(payload)
}

// ───────────────────────── MiniMax Code 国内 ─────────────────────────
/** 解析 get_membership_info（与 dsh-connect-minimaxcode 的 parseCreditSummary 同口径）。 */
export function parseMiniMaxMembership(doc) {
  if (!doc || typeof doc !== 'object') throw new Error('MiniMax 响应为空')
  const base = doc.base_resp
  if (base && num(base.status_code) !== undefined && num(base.status_code) !== 0) throw new Error(`MiniMax 业务码 ${base.status_code}${base.status_msg ? ' · ' + redact(base.status_msg, 80) : ''}`)
  const s = doc.op_credit_summary
  let total, purchased, free
  if (s && typeof s === 'object') {
    total = num(s.total_remaining_amount)
    if (total !== undefined) {
      purchased = num(s.purchased_remaining_amount) ?? 0
      free = num(s.free_remaining_amount) ?? total - purchased
    }
  }
  if (total === undefined) total = num(doc.opcredit_balance) ?? num(doc.total_remains_credit)
  if (total === undefined) throw new Error('MiniMax 会员响应里没有积分字段')
  purchased = purchased ?? 0
  free = free ?? Math.max(0, total - purchased)
  const parts = []
  if (free > 0 || purchased === 0) parts.push({ name: '免费/赠送积分', remain: Math.round(free * 1000) / 1000 })
  if (purchased > 0) parts.push({ name: '购买积分', remain: Math.round(purchased * 1000) / 1000 })
  const bits = []
  const planName = typeof doc.plan_name === 'string' && doc.plan_name.trim() ? doc.plan_name.trim() : ''
  if (planName) bits.push(planName)
  bits.push(`免费 ${fmtAmount(free)}` + (purchased > 0 ? ` · 购买 ${fmtAmount(purchased)}` : ''))
  if (doc.expires_at && num(doc.expires_at) > 0) {
    const e = num(doc.expires_at)
    bits.push(`套餐到 ${fmtDateTime(e > 0xe8d4a51000 ? e : e * 1000)}`)
  }
  return {
    kind: 'credits', unit: '积分',
    remaining: Math.round(total * 1000) / 1000,
    free: Math.round(free * 1000) / 1000,
    purchased: Math.round(purchased * 1000) / 1000,
    parts,
    ...(planName ? { plan: planName } : {}),
    summary: bits.join(' · '),
  }
}

async function queryMiniMax() {
  const file = join(homedir(), '.minimax', 'auth', 'prod', 'cn', 'mcode-public', 'auth.json')
  let doc
  try { doc = await readJsonText(file) } catch { throw new Error('未找到 MiniMax Code 桌面登录态（~/.minimax/auth/prod/cn/mcode-public/auth.json）') }
  const records = doc.records && typeof doc.records === 'object' ? Object.values(doc.records) : []
  // 账户端点只认桌面 App 的 OAuth 令牌（mmoat_ 前缀）；本地网关 JWT 调它必 401。
  const cands = records.filter((r) => r && typeof r.accessToken === 'string' && r.accessToken.length > 0)
  const rec = cands.find((r) => r.accessToken.startsWith('mmoat_')) || cands[0]
  if (!rec) throw new Error('MiniMax Code 桌面登录态里没有 OAuth 令牌（在 MiniMax Code 桌面端登录）')
  if (num(rec.expiresAtMs) && rec.expiresAtMs < Date.now() - 60_000) throw new Error('MiniMax Code 登录令牌已过期（由桌面端续期，打开一次 MiniMax Code 即可）')
  const payload = await fetchJson('https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${rec.accessToken}` },
    body: '{}',
    signal: AbortSignal.timeout(15_000),
  }, 'MiniMax')
  return parseMiniMaxMembership(payload)
}

// ───────────────────────── Qoder 国际版 ─────────────────────────
/** 解析 /sash/api/v2/me/usage（与 dsh-connect-qoder 的 creditsTotal 同口径）。 */
export function parseQoderUsage(usage) {
  if (!usage || typeof usage !== 'object') throw new Error('Qoder 上游没有返回用量文档')
  let remaining = 0
  let total = 0
  let seen = false
  const parts = []
  const take = (bucket, name) => {
    if (!bucket || typeof bucket !== 'object') return
    const t = num(bucket.total)
    const u = num(bucket.used) ?? 0
    const r = num(bucket.remaining) ?? (t !== undefined ? Math.max(0, t - u) : undefined)
    if (t === undefined && r === undefined) return
    seen = true
    if (t !== undefined) total += t
    if (r !== undefined) remaining += r
    parts.push({ name, remain: Math.round((r ?? 0) * 100) / 100, ...(t !== undefined ? { size: Math.round(t * 100) / 100, used: Math.round(u * 100) / 100 } : {}) })
  }
  take(usage.userQuota, '套餐额度')
  take(usage.addOnQuota, '加赠额度')
  if (usage.orgResourcePackage && num(usage.orgResourcePackage.cap) !== undefined) {
    take({ total: usage.orgResourcePackage.cap, used: usage.orgResourcePackage.used, remaining: usage.orgResourcePackage.remaining }, '团队资源包')
  }
  if (!seen) throw new Error('Qoder 用量文档里没有积分字段')
  const PLAN = { personal_professional_trial: 'Pro 试用', personal_professional: 'Pro 个人版', personal_free: '个人免费版', personal: '个人版' }
  const rawType = typeof usage.userType === 'string' ? usage.userType : ''
  const plan = PLAN[rawType] || rawType
  const expiresAt = num(usage.expiresAt)
  const bits = parts.filter((p) => p.size !== undefined).map((p) => `${p.name.replace('额度', '')} ${fmtAmount(p.remain)}/${fmtAmount(p.size)}`)
  if (expiresAt) bits.push(`${plan && /试用/.test(plan) ? '试用' : '有效期'}至 ${fmtDateTime(expiresAt)}`)
  if (usage.isQuotaExceeded === true) bits.push('已超额')
  return {
    kind: 'credits', unit: '积分',
    remaining: Math.round(remaining * 100) / 100,
    total: total > 0 ? Math.round(total * 100) / 100 : undefined,
    parts,
    ...(plan ? { plan } : {}),
    ...(expiresAt ? { expiresAt, trial: /trial$/.test(rawType) } : {}),
    ...(usage.isQuotaExceeded === true ? { exceeded: true } : {}),
    summary: bits.join(' · '),
  }
}

let qoderModulePromise
async function loadQoderModule() {
  if (!qoderModulePromise) {
    qoderModulePromise = (async () => {
      const lib = fileURLToPath(new URL('../../@bokutake/dsh-connect-qoder/lib/', import.meta.url))
      const candidates = [lib, join(dshHome(), 'profiles', 'desktop', 'node_modules', '@bokutake', 'dsh-connect-qoder', 'lib')]
      for (const dir of candidates) {
        if (!existsSync(dir)) continue
        const chunk = (await readdir(dir)).find((n) => /^host-heartbeat-.*\.js$/.test(n))
        if (!chunk) continue
        return await import(pathToFileURL(join(dir, chunk)).href)
      }
      throw new Error('未找到 @bokutake/dsh-connect-qoder 的宿主模块（插件未安装）')
    })().catch((e) => { qoderModulePromise = undefined; throw e })
  }
  return qoderModulePromise
}

function pickClass(mod, method) {
  for (const v of Object.values(mod)) {
    if (typeof v === 'function' && v.prototype && typeof v.prototype[method] === 'function') return v
  }
  return undefined
}

async function queryQoder() {
  const mod = await loadQoderModule()
  const Store = pickClass(mod, 'vaultAccounts')
  const Client = pickClass(mod, 'fetchUsage')
  if (!Store || !Client) throw new Error('Qoder 连接器模块版本不匹配（找不到账号库或用例客户端）')
  const store = new Store('global')
  const vault = await store.vaultAccounts()
  const pat = Array.isArray(vault) ? vault.find((a) => a && typeof a.pat === 'string' && a.pat)?.pat : undefined
  if (!pat) throw new Error('Qoder 国际版尚未登录（~/.dsh/.qoder-accounts.global.json 里没有 PAT）')
  const client = new Client('global')
  const usage = await client.fetchUsage(pat)
  return parseQoderUsage(usage)
}

// ───────────────────────── SCNET（经 dsh-model 引擎） ─────────────────────────
async function queryScnet() {
  return {
    kind: 'metered', unit: '',
    remaining: null,
    summary: '按 token 计量 · 上游未提供剩余额度读数',
    note: 'SCNet 的赠送额度（实名后 1 亿 Token，至 2026-12-31）由超算互联网按 token 扣减，dsh-model 引擎与公开 API 都没有余额查询口；这里只能确认它可用，不能给出剩余数字。',
  }
}

const QUERIERS = { workbuddy: queryWorkBuddy, 'workbuddy-global': queryWorkBuddyGlobal, qwenwork: queryQwenWork, trae: queryTrae, minimaxcode: queryMiniMax, qoder: queryQoder, scnet: queryScnet }

export class QuotaService {
  constructor(options = {}) {
    this.logger = options.logger || null
    this.ttlMs = Math.max(5000, Number(options.ttlMs || process.env.EGG_QUOTA_TTL_MS) || DEFAULT_TTL_MS)
    this.errorTtlMs = ERROR_TTL_MS
    this.timeoutMs = Number(options.timeoutMs) || SOURCE_TIMEOUT_MS
    this.queries = options.queries || QUERIERS
    this.cache = new Map()
    this.lastGood = new Map()
    this.inflight = new Map()
  }

  ids() { return Object.keys(this.queries) }

  async #one(id, refresh, now) {
    const hit = this.cache.get(id)
    if (!refresh && hit && now - hit.at < (hit.value.ok ? this.ttlMs : this.errorTtlMs)) return hit.value
    if (!refresh && this.inflight.has(id)) return this.inflight.get(id)
    const run = (async () => {
      const def = SOURCE_DEFAULTS[id] || {}
      const t0 = Date.now()
      try {
        const partial = await withTimeout(Promise.resolve().then(() => this.queries[id]()), this.timeoutMs, def.label || id)
        if (!partial || typeof partial !== 'object') throw new Error('额度查询没有返回结果')
        const value = { id, label: def.label || id, emoji: def.emoji || '🥚', ok: true, status: partial.status || 'ok', at: Date.now(), latencyMs: Date.now() - t0, ...partial }
        this.lastGood.set(id, value)
        this.cache.set(id, { at: Date.now(), value })
        return value
      } catch (e) {
        const msg = redact(e?.message || e || '未知错误')
        const prev = this.lastGood.get(id)
        try { this.logger?.warn?.(`dsh-egg: 额度查询 ${id} 失败：${msg}`) } catch {}
        const value = {
          id, label: def.label || id, emoji: def.emoji || '🥚', ok: false, status: 'error', error: msg, at: Date.now(), latencyMs: Date.now() - t0,
          ...(prev ? { previous: { remaining: prev.remaining, total: prev.total, summary: prev.summary, parts: prev.parts || [], at: prev.at, stale: true } } : {}),
        }
        this.cache.set(id, { at: Date.now(), value })
        return value
      }
    })()
    this.inflight.set(id, run)
    try { return await run } finally { this.inflight.delete(id) }
  }

  /**
   * @param {{id?: string, refresh?: boolean}} opts id 为空时并行查全部来源
   * @returns {Promise<{ok: boolean, at: number, ttlMs: number, sources: Record<string, any>}>}
   */
  async get(opts = {}) {
    const ids = opts.id ? [String(opts.id)] : this.ids()
    if (!ids.length || ids.some((id) => typeof this.queries[id] !== 'function')) return { ok: false, error: `未知来源 ${opts.id}`, at: Date.now(), ttlMs: this.ttlMs, sources: {} }
    const now = Date.now()
    const values = await Promise.all(ids.map((id) => this.#one(id, !!opts.refresh, now)))
    const sources = {}
    for (const v of values) sources[v.id] = v
    return { ok: true, at: Date.now(), ttlMs: this.ttlMs, sources }
  }
}

export const __test__ = { QUERIERS }
