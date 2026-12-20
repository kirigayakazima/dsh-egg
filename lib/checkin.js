// dsh-egg 独立只读签到模块：直接用各家现有 accessToken 执行 Trae CN 与 MiniMax Code 每日签到。
// 安全红线：不写任何凭据文件、不调用 refreshToken、不打印/不返回任何 token；出错只回脱敏后的短消息。
// WorkBuddy 继续由原生连接器 dsh-connect-workbuddy 自己签到，避免重复请求与令牌轮换互顶。
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { EGG_HOME } from './config.js'

const CHECKIN_TZ = 'Asia/Shanghai'
const CHECKIN_STATE_PATH = join(EGG_HOME, 'checkin.json')
const TRAE_API = 'https://api.trae.cn'
const MINIMAX_ORIGIN = 'https://agent.minimax.cn'

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function redact(text, max = 220) {
  let s = String(text || '').replace(/\s+/g, ' ').trim()
  s = s.replace(/eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[jwt]')
  s = s.replace(/(?:Bearer|Cloud-IDE-JWT)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '[auth]')
  s = s.replace(/mmoat_[A-Za-z0-9._-]{10,}/gi, '[token]')
  s = s.replace(/pt-[A-Za-z0-9._-]{10,}/gi, '[pat]')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function num(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

export function beijingDayKey(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CHECKIN_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now))
  const get = (t) => parts.find((p) => p.type === t)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

async function readJsonText(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

async function writeJsonAtomic(file, data) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  await rename(tmp, file)
}

// ───────────────────────── Trae CN ─────────────────────────
export function parseTraeCheckinStatus(envelope) {
  if (!envelope || typeof envelope !== 'object') throw new Error('Trae 签到状态响应为空')
  if (envelope.code && Number(envelope.code) !== 0) {
    throw new Error(`Trae 查询签到状态失败（code ${envelope.code}：${redact(envelope.message || '', 80)}）`)
  }
  const d = (envelope.data && typeof envelope.data === 'object') ? envelope.data : envelope
  const credits = (num(d.credits) || 0) + (num(d.extra_credits) || 0)
  return { checkedIn: d.checked_in === true, ...(credits > 0 ? { credits } : {}) }
}

function traeHeaders(token, deviceId) {
  return {
    authorization: `Cloud-IDE-JWT ${token}`,
    'content-type': 'application/json',
    'user-agent': 'VSCode 1.107.1 (TRAE SOLO CN)',
    'x-user-region': 'CN',
    'package-type': 'stable_cn',
    'x-lscbd-aid': '787976',
    'x-lscbd-platform': 'windows',
    'app-version': '0.1.51',
    accept: '*/*',
    'x-request-id': randomUUID().replace(/-/g, ''),
    'x-device-brand': 'To be filled by O.E.M.',
    'x-device-type': 'windows',
    'x-lgw-req-sdk-type': '3',
    ...(deviceId ? { 'x-device-id': deviceId } : {}),
  }
}

async function runTraeCheckin({ fetchImpl = fetch, authFile } = {}) {
  const file = authFile || join(dshHome(), '.trae-auth.cn.json')
  let doc
  try {
    doc = await readJsonText(file)
  } catch {
    throw new Error('未找到 Trae CN 登录凭据（~/.dsh/.trae-auth.cn.json）')
  }
  const c = Array.isArray(doc.credentials) ? doc.credentials.find((x) => x && x.accessToken) : undefined
  if (!c) throw new Error('Trae CN 凭据里没有 accessToken（先在 Trae 里登录）')
  if (num(c.expiresAtMs) && c.expiresAtMs < Date.now() - 60_000) {
    throw new Error('Trae CN 登录凭据已过期（在 Trae 里重新登录）')
  }
  const hdrs = traeHeaders(c.accessToken, c.deviceId || doc.deviceId || '')
  const post = async (path) => {
    const res = await fetchImpl(`${TRAE_API}${path}`, {
      method: 'POST',
      headers: hdrs,
      body: '{}',
      signal: AbortSignal.timeout(15_000),
    })
    const text = await res.text()
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Trae 登录无效或已过期（HTTP ${res.status}）`)
    }
    if (!res.ok) throw new Error(`Trae HTTP ${res.status}: ${redact(text, 120)}`)
    return text ? JSON.parse(text) : {}
  }

  const st = parseTraeCheckinStatus(await post('/trae/api/v2/ug/checkin_credits/status'))
  if (st.checkedIn) {
    return {
      source: 'trae',
      label: 'Trae CN',
      ok: true,
      state: 'already',
      message: '今天已经签过了',
    }
  }
  const r = await post('/trae/api/v2/ug/checkin_credits/claim')
  if (r.code !== undefined && Number(r.code) !== 0) {
    throw new Error(`Trae 签到失败（code ${r.code}：${redact(r.message || '', 80)}）`)
  }
  return {
    source: 'trae',
    label: 'Trae CN',
    ok: true,
    state: 'signed',
    ...(st.credits ? { credit: st.credits } : {}),
    message: st.credits ? `签到成功 +${st.credits} 积分` : '签到成功',
  }
}

// ───────────────────────── MiniMax Code CN ─────────────────────────
export function parseMiniMaxSigninPanel(data) {
  if (!data || typeof data !== 'object') throw new Error('MiniMax 签到状态响应为空')
  const days = Array.isArray(data.days) ? data.days : []
  const list = days
    .map((day) => ({
      dayNo: Number(day.day_no) || 0,
      points: Number(day.points) || 0,
      bonusPoints: Number(day.bonus_points) || 0,
      status: Number(day.status) || 4,
      isToday: Boolean(day.is_today),
    }))
    .sort((a, b) => a.dayNo - b.dayNo)
  const today = list.find((d) => d.isToday) || null
  return {
    days: list,
    today,
    claimable: list.some((d) => d.status === 2),
  }
}

async function runMiniMaxCheckin({ fetchImpl = fetch, authFile } = {}) {
  const file = authFile || join(homedir(), '.minimax', 'auth', 'prod', 'cn', 'mcode-public', 'auth.json')
  let doc
  try {
    doc = await readJsonText(file)
  } catch {
    throw new Error('未找到 MiniMax Code 桌面登录态（~/.minimax/auth/prod/cn/mcode-public/auth.json）')
  }
  const records = Array.isArray(doc?.records) ? doc.records : (doc?.accessToken ? [doc] : Object.values(doc || {}))
  const cands = records.filter((r) => r && typeof r.accessToken === 'string' && r.accessToken.length > 0)
  const rec = cands.find((r) => r.accessToken.startsWith('mmoat_')) || cands[0]
  if (!rec) throw new Error('MiniMax Code 桌面登录态里没有 OAuth 令牌（打开 MiniMax Code 登录）')
  if (num(rec.expiresAtMs) && rec.expiresAtMs < Date.now() - 60_000) {
    throw new Error('MiniMax Code 登录令牌已过期（打开一次 MiniMax Code 即可自动续期）')
  }
  const tz = encodeURIComponent(CHECKIN_TZ)
  const baseHeaders = {
    accept: 'application/json',
    'user-agent': 'MiniMaxCode',
    'x-mavis-desktop-channel': 'desktop',
    authorization: `Bearer ${rec.accessToken}`,
  }
  const call = async (url, method = 'GET') => {
    const res = await fetchImpl(url, {
      method,
      headers: method === 'POST' ? { ...baseHeaders, 'content-type': 'application/json' } : baseHeaders,
      ...(method === 'POST' ? { body: '{}' } : {}),
      signal: AbortSignal.timeout(15_000),
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    if (!res.ok) throw new Error(`MiniMax 签到接口 HTTP ${res.status}: ${redact(text, 120)}`)
    if (!json || typeof json !== 'object') throw new Error('MiniMax 签到接口返回非 JSON')
    const code = typeof json.base_resp?.status_code === 'number' ? json.base_resp.status_code : 0
    if (code !== 0) throw new Error(`MiniMax 签到报错（${code}：${redact(json.base_resp?.status_msg || '', 80)}）`)
    if (!json.data || typeof json.data !== 'object') throw new Error('MiniMax 签到接口缺少 data')
    return json.data
  }

  const panel = parseMiniMaxSigninPanel(
    await call(`${MINIMAX_ORIGIN}/minimax-cloud/api/v1/signin/status?timezone_id=${tz}`, 'GET'),
  )
  if (!panel.claimable && panel.today && panel.today.status === 3) {
    return {
      source: 'minimaxcode',
      label: 'MiniMax Code',
      ok: true,
      state: 'already',
      dayNo: panel.today.dayNo,
      message: `今天（第 ${panel.today.dayNo} 天）已经签过了`,
    }
  }
  const claimed = await call(`${MINIMAX_ORIGIN}/minimax-cloud/api/v1/signin/claim?timezone_id=${tz}`, 'POST')
  const resultCode = Number(claimed.claim_result) || 0
  const points = Number(claimed.points) || 0
  const dayNo = Number(claimed.day_no) || panel.today?.dayNo || 0
  if (resultCode === 2) {
    return {
      source: 'minimaxcode',
      label: 'MiniMax Code',
      ok: true,
      state: 'already',
      dayNo,
      message: `今天（第 ${dayNo} 天）已经签过了`,
    }
  }
  if (resultCode === 1) {
    return {
      source: 'minimaxcode',
      label: 'MiniMax Code',
      ok: true,
      state: 'signed',
      dayNo,
      credit: points,
      message: `签到成功：第 ${dayNo} 天，+${points} 分`,
    }
  }
  return {
    source: 'minimaxcode',
    label: 'MiniMax Code',
    ok: false,
    state: 'unknown',
    message: `未知签到结果（claim_result=${resultCode}）`,
  }
}

export class CheckinService {
  constructor({ logger = console, statePath = CHECKIN_STATE_PATH, fetchImpl = fetch } = {}) {
    this.logger = logger
    this.statePath = statePath
    this.fetchImpl = fetchImpl
    this.inflight = null
  }

  async run() {
    if (this.inflight) return this.inflight
    this.inflight = this._runAll().finally(() => { this.inflight = null })
    return this.inflight
  }

  async _runAll() {
    const day = beijingDayKey()
    const at = new Date().toISOString()
    const tasks = [
      { id: 'trae', label: 'Trae CN', fn: () => runTraeCheckin({ fetchImpl: this.fetchImpl }) },
      { id: 'minimaxcode', label: 'MiniMax Code', fn: () => runMiniMaxCheckin({ fetchImpl: this.fetchImpl }) },
    ]
    const settled = await Promise.all(
      tasks.map(async (t) => {
        try {
          return await t.fn()
        } catch (e) {
          return {
            source: t.id,
            label: t.label,
            ok: false,
            state: 'failed',
            error: redact(e?.message || e, 180),
          }
        }
      }),
    )
    // WorkBuddy 刻意不在此处直签：由原生连接器 dsh-connect-workbuddy 负责，避免双端刷新互顶
    settled.push({
      source: 'workbuddy',
      label: 'WorkBuddy',
      ok: true,
      state: 'delegated',
      message: '由原生 WorkBuddy 连接器负责签到（避免令牌轮换冲突）',
    })
    const payload = { ok: true, day, at, results: settled }
    try { await writeJsonAtomic(this.statePath, payload) } catch (e) {
      this.logger?.warn?.(`dsh-egg: 写入签到状态失败：${e?.message || e}`)
    }
    return payload
  }

  async lastState() {
    try { return await readJsonText(this.statePath) } catch { return null }
  }
}
